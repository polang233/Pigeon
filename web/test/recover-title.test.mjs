import test from 'node:test';
import assert from 'node:assert/strict';
import liveCase from './live-case.mjs';
import { mapLive, mergeNote } from '../src/backend/adapt.js';
import { connectLive } from '../src/backend/live.js';
import { createStore } from '../src/store.js';
import { devicePage, stateOf } from '../src/core/pages.js';
import { t } from '../src/i18n.js';
import { NOW } from './helpers.mjs';

const media = globalThis.matchMedia;
globalThis.matchMedia = () => ({ matches: true });
const { stageInspectorHTML } = await import('../src/views/stage-inspector.js');
if (media) globalThis.matchMedia = media;
else delete globalThis.matchMedia;

const from = { agent: 'claude', session: 'lead', cwd: '/demo/roost' };
const to = { agent: 'codex', session: 'thread', title: '之前的会话名' };
const note = { band: 'b-1234567890', kind: 'send', from, to, state: 'home', created: NOW - 10, updated: NOW };
const lofts = sessions => ({ lofts: [{ id: 'local', sessions }] });
const agent = a => ({ t: 'agent', d: 'local', a });
function inspector(ctx) {
  const win = globalThis.window;
  globalThis.window = { Pigeon: { Brand: { svg: () => '' } } };
  ctx.after(() => { if (win) globalThis.window = win; else delete globalThis.window; });
  return (st, sel) => String(stageInspectorHTML(st, sel));
}

liveCase('冷启动只读列表，用收发双方、目录名和编号区分任务。lofts 推送可进入错误详情，下一轮清除', async ctx => {
  const render = inspector(ctx);
  const session = { id: 'lead', agent: 'claude', title: '主对话', state: 'idle' };
  const routes = {
    '/api/lofts': lofts([session]), '/api/detect': { claude: { installed: true } },
    '/api/settings': { dispatch: { seeded: 99 } }, '/api/queue': { items: [] },
    '/api/notes': { notes: [{ ...note, retryable: true, answer_preview: '不要用回信做标题' }] },
  };
  const requests = [];
  globalThis.fetch = async path => {
    requests.push(path);
    return { ok: true, json: async () => structuredClone(routes[path] || {}) };
  };
  let stream;
  globalThis.EventSource = class { constructor() { stream = this; } close() {} };
  globalThis.document = { addEventListener() {}, activeElement: null };
  const { data, backend } = await connectLive(routes['/api/lofts']);
  const { state: st } = createStore(data, {}, { backend });
  assert.equal(st.T[0].title, 'Claude Code → Codex · roost · b-1234567890');
  assert.equal(st.T[0].body, undefined);
  assert.equal(st.T[0].preview, undefined);
  assert.match(render(st, agent('claude')), /roost · b-1234567890/);
  const push = async s => {
    stream.onmessage({ data: JSON.stringify({ type: 'lofts', lofts: lofts([s]) }) });
    await new Promise(resolve => setTimeout(resolve, 70));
  };
  await push({ ...session, state: 'error', error: '<限流>', detail: '过时的进度' });
  const page = devicePage(st, 'local');
  assert.equal(stateOf(st, page.nodes.find(n => n.a === 'claude')), 'error');
  const h = render(st, agent('claude'));
  assert.match(h, /data-si-session="lead"/);
  assert.match(h, /&lt;限流&gt;/);
  assert.equal(st.T[0].state, 'home');
  const sel = { t: 'session', id: 'lead', detail: true };
  const detail = render(st, sel);
  assert.match(detail, /role="alert".*?&lt;限流&gt;/);
  assert.doesNotMatch(detail, /<限流>|过时的进度|retry-session/);
  await push({ ...session, state: 'run', error: '上次错误' });
  assert.equal(st.S.find(s => s.id === 'lead').error, undefined);
  assert.doesNotMatch(render(st, sel), /role="alert"|限流|上次错误/);
  assert.ok(!requests.some(p => p.startsWith('/api/notes/')));
});

test('无预览时不借用对话名、回信、原因或正文。显式标题和迟到的预览优先', () => {
  const cold = mergeNote(null, { ...note, error: '错误原文', answer_preview: '回信原文' });
  const other = { ...note, band: 'b-1234567891', to: { ...to, cwd: 'F:\\demo\\other\\' } };
  const { T } = mapLive({ notes: [cold, other] }, NOW);
  assert.deepEqual(T.map(x => x.title), ['Claude Code → Codex · other · b-1234567891', 'Claude Code → Codex · roost · b-1234567890']);
  const late = mergeNote(cold, { ...note, state: 'queued', updated: NOW - 5, preview: '检查格式。第二句' });
  assert.equal(mapLive({ notes: [late] }, NOW).T[0].title, '检查格式');
  const explicit = { ...note, to: { ...to, title: '只属于任务', explicit_title: true, cwd: '/demo/project' } };
  const st = mapLive({ notes: [explicit] }, NOW);
  assert.equal(st.T[0].title, '只属于任务');
  assert.equal(st.S.find(s => s.id === 'thread').title, 'project');
});

test('确认队列保留原文供核对，标题不读 text，旧字段不影响标题或预览', () => {
  const q = { id: 'q', kind: 'cross', band: note.band, from, to: { agent: 'codex' }, text: '私密原文' };
  const sensitive = { ...q, to: { ...q.to, title: '私密标题' }, preview: '私密预览', secrets: ['API key'] };
  const asking = { ...note, state: 'asking', kind: 'new', to: q.to };
  for (const raw of [{ queue: [q] }, { queue: [sensitive] }, { queue: [sensitive], notes: [asking] }]) {
    const st = mapLive(raw, NOW);
    assert.equal(st.T[0].body, q.text);
    assert.equal(st.Q[0].text, q.text);
    assert.doesNotMatch([st.T[0].title, ...st.S.map(s => s.title)].join(' '), /私密原文/);
    if (raw.queue[0] === sensitive) assert.equal(st.T[0].title, '私密标题');
  }
  const token = 'npm_' + 'z'.repeat(32);
  const st = mapLive({ notes: [{ ...note, preview: '核对 ' + token }] }, NOW);
  assert.doesNotMatch(st.T[0].title, /npm_zz/);
});

test('未列出对话可从较早记录补目录，跨设备或工具撞号时不串名，保留占位提示和跳转限制', () => {
  const older = { ...note, band: 'b-1234567891', created: NOW - 20 };
  const newer = { ...note, from: { agent: 'claude', session: 'lead' }, to: { agent: 'codex' } };
  const raw = { notes: [newer, older], lofts: { lofts: [
    { id: 'local', sessions: [{ agent: 'codex', id: 'lead', title: '另一个工具' }] },
    { id: 'remote', sessions: [{ agent: 'claude', id: 'lead', title: '另一台设备' }] },
  ] } };
  const st = mapLive(raw, NOW);
  const sender = st.S.find(s => s.id === st.T[0].from);
  assert.equal(sender.title, 'roost');
  assert.equal(sender.stub, true);
  assert.equal(sender.note, t('live.session.unlisted.tip'));
  assert.equal(st.S.find(s => s.id === st.T[0].to).noResume, true);
  assert.deepEqual(st.S.slice(0, 2).map(s => s.title), ['另一个工具', '另一台设备']);
  const known = mapLive({ notes: [note], lofts: lofts([{ id: 'lead', agent: 'claude' }]) }, NOW);
  assert.equal(known.S[0].title, 'roost');
});

test('缺少目录和标题的旧记录只用标准会话编号尾段区分，盘符和任意标识都不当标题', () => {
  const id = '00000000-0000-0000-0000-0000abcdef12';
  const st = mapLive({ notes: [{ ...note, from: { agent: 'claude', session: id, cwd: 'D:\\' },
    to: { agent: 'codex', session: 'private-label' } }] }, NOW);
  assert.equal(st.S[0].title, t('live.session.untitled') + ' · abcdef12');
  assert.equal(st.S[1].title, t('live.session.unlisted'));
  assert.equal(st.T[0].title, 'Claude Code → Codex · b-1234567890');
});

test('刚失败的 run 通过任务看原因，不把临时线程当成对话。真实状态、新一轮和过期记录优先', ctx => {
  const render = inspector(ctx);
  const failed = { id: 'pg-1', from, title: '核查', status: 'failed', started: NOW - 300, ended: NOW - 200, thread: 'work', summary: '<失败>', temp: true };
  const st = mapLive({ runs: [failed], notes: [{ ...note, state: 'delivered' }] }, NOW);
  const target = st.S.find(s => s.id === 'work');
  assert.equal(target.state, 'error');
  assert.equal(target.noResume, true);
  const h = render(st, agent('codex'));
  assert.match(h, /data-action="open-task" data-id="pg-1"/);
  assert.match(h, /&lt;失败&gt;/);
  assert.doesNotMatch(h, /data-si-session="work"|<失败>/);
  const newer = { ...failed, id: 'pg-2', started: NOW, status: 'running', ended: 0, summary: '' };
  for (const runs of [[failed, newer], [newer, failed]]) {
    const s = mapLive({ runs }, NOW).S.find(s => s.id === 'work');
    assert.equal(s.state, 'run');
    assert.equal(s.error, undefined);
    assert.equal(s.failedTask, undefined);
  }
  const real = mapLive({ runs: [failed], lofts: lofts([{ agent: 'codex', id: 'work', state: 'wait' }]) }, NOW);
  assert.equal(real.S[0].state, 'wait');
  assert.equal(mapLive({ runs: [failed] }, NOW + 600000).S.find(s => s.id === 'work').state, 'idle');
});
