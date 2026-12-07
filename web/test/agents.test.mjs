// 接入 agent：演示里的描述和插件的一致、按行比对、已添加的才列进接入、演示里添加移除还原走得通
import test from 'node:test';
import assert from 'node:assert/strict';
import { lineDiff, hunks, diffCount } from '../src/core/diff.js';
import { mapLive, agentsFromWire } from '../src/backend/adapt.js';
import { AG } from '../src/core/labels.js';
import { CATALOG as DEMO, FILES, demoAfter } from '../src/data/agents-demo.js';
import { leadOptions } from '../src/core/names.js';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';

test('演示里的 agent 描述和插件 catalog.mjs 一致（名字、颜色、几个位置、配置文件在哪）', async () => {
  delete process.env.CODEX_HOME; // 只读描述，不碰文件；Codex 的位置按默认的 ~/.codex 比
  const { CATALOG, publicFamily } = await import('../../plugin/scripts/lib/catalog.mjs');
  const pick = f => ({ id: f.id, name: f.name, short: f.short, color: f.color, letter: f.letter, receive: f.receive, blurb: f.blurb,
    places: f.places.map(p => ({ id: p.id, label: p.label, kind: p.kind, surface: p.surface, optional: !!p.optional, file: p.file || '' })) });
  assert.deepEqual(DEMO.map(pick), CATALOG.map(publicFamily).map(pick));
});

test('按行比对：只标出改了的行，前后留几行，中间省掉', () => {
  const a = ['{', '  "a": 1', '  "b": 2', '  "c": 3', '  "d": 4', '  "e": 5', '  "f": 6', '}', ''].join('\n');
  const b = a.replace('"f": 6', '"f": 6,\n  "pigeon": {}');
  const d = lineDiff(a, b);
  assert.deepEqual(diffCount(d), { add: 2, del: 1 });
  const h = hunks(d, 1);
  assert.equal(h[0].t, '…');
  assert.deepEqual(h.filter(x => x.t !== '…').map(x => x.t + x.s), [' ' + '  "e": 5', '-  "f": 6', '+  "f": 6,', '+  "pigeon": {}', ' }']);
  assert.deepEqual(diffCount(lineDiff(null, '{}\n')), { add: 1, del: 0 });
});

const wire = (extra = {}) => ({
  wrapper: '/x/.config/pigeon/pigeon-mcp',
  agents: [
    { id: 'codex', name: 'Codex', color: '#3fc7a4', places: [{ id: 'config', kind: 'toml', file: '~/.codex/config.toml' }], status: { config: { present: true } }, added: { places: ['config'] }, detected: true },
    { id: 'cursor', name: 'Cursor', color: '#c3c7d1', places: [{ id: 'config', kind: 'json', file: '~/.cursor/mcp.json' }], status: { config: { present: false } }, added: null, detected: true },
    { id: 'gemini', name: 'Gemini CLI', short: 'Gemini', color: '#4f8df5', letter: 'G', places: [{ id: 'config', kind: 'json', file: '~/.gemini/settings.json' }], status: { config: { present: true } }, added: { places: ['config'] }, prefs: { send: 'yes', read: 'masked' } },
    { id: 'deepseek', name: 'DeepSeek Harness', places: [], status: {}, added: { places: [] } },
  ],
  custom: [{ id: 'x-zed', name: 'Zed', custom: true, added: { places: [] }, seen: { at: 1, clientName: 'zed' }, places: [], status: {} }],
  ...extra,
});
const raw = agents => ({ lofts: { lofts: [{ id: 'local', name: '这台 Mac', sessions: [] }] }, detect: { codex: { installed: true }, cursor: { installed: true }, deepseek: { installed: true } }, settings: { lead: { kind: 'agent', agent: 'gemini', loft: 'local' } }, agents });

test('已添加的才列进本机的接入；后加的几家登记了名字颜色，能当指挥', () => {
  const st = mapLive(raw(wire()), 0);
  const conn = st.CONN.local.map(c => c.a);
  assert.deepEqual(conn, ['codex', 'dsh', 'gemini', 'x-zed'], '检测到但没添加的 Cursor 不列');
  assert.equal(AG.gemini.name, 'Gemini CLI');
  assert.equal(AG.gemini.c, '#4f8df5');
  assert.ok(leadOptions(st).includes('gemini@local'));
  assert.deepEqual(st.lead, { kind: 'agent', agent: 'gemini', dev: 'local' }, '设置里的指挥是 Gemini CLI，读得进来');
  const g = st.AGS.list.find(f => f.a === 'gemini');
  assert.deepEqual(g.prefs, { send: 'yes', read: 'masked' });
  assert.equal(st.AGS.list.find(f => f.a === 'dsh').id, 'deepseek', '界面里是 dsh，接口里是 deepseek');
  // 没有 agent 列表（旧版应用）：照旧按检测到的列
  const old = mapLive(raw(null), 0);
  assert.ok(old.CONN.local.some(c => c.a === 'cursor' && c.na));
  assert.equal(agentsFromWire({}), null);
});

test('演示：添加一家看得到会改的那几行，确认后出现在接入里，改过的文件多一笔；移除、还原', () => {
  const s = createStore(createMock(0), {}, { clock: () => 1000 });
  const ags = s.reloadAgents();
  assert.ok(ags.list.find(f => f.a === 'codex').added);
  assert.ok(!s.state.CONN[s.state.home].some(c => c.a === 'copilot'));
  const p = s.planAgent({ agent: 'copilot' });
  assert.equal(p.ok, true);
  assert.equal(p.files[0].before, FILES['~/Library/Application Support/Code/User/mcp.json']);
  assert.match(p.files[0].after, /"servers": \{\n\t\t"pigeon": \{\n\t\t\t"type": "stdio"/);
  const r = s.addAgent({ agent: 'copilot', send: 'no' });
  assert.equal(r.ok, true);
  assert.ok(s.state.CONN[s.state.home].some(c => c.a === 'copilot'));
  assert.equal(s.state.AGS.list.find(f => f.a === 'copilot').prefs.send, 'no');
  s.loadChanges();
  assert.match(s.state.CHG.list[0].why, /添加 GitHub Copilot/);
  s.removeAgent({ agent: 'copilot' });
  assert.ok(!s.state.CONN[s.state.home].some(c => c.a === 'copilot'));
  const legacy = s.state.CHG.list.find(e => e.op === 'legacy');
  assert.equal(s.restoreChange(legacy.id).needForce, true, '旧备份要确认才整份换回');
  assert.equal(s.restoreChange(legacy.id, true).how, 'whole');
  const other = s.planAgent({ agent: 'other', name: 'Zed Editor' });
  assert.equal(other.agent, 'x-zed-editor');
  assert.match(other.manual[0].json, /x-zed-editor/);
});

test('演示：往 JSON 里加一项的几种样子都是合法 JSON', () => {
  for (const f of DEMO) for (const p of f.places.filter(x => x.kind === 'json')) {
    for (const before of [FILES[p.file] ?? null, null, '{\n  "mcpServers": {}\n}\n']) {
      const after = demoAfter(f, p, before);
      const plain = after.replace(/\/\/[^\n]*/g, '');
      assert.doesNotThrow(() => JSON.parse(plain), `${f.id}：${after}`);
    }
  }
});
