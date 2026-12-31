// node --test tools/preview.test.mjs。只用内存中的产物，不开浏览器或服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { runInNewContext } from 'node:vm';
import { buildPreview } from './preview.mjs';

const html = buildPreview();
const scripts = [...html.matchAll(/<script(?: type="([^"]+)")?>([\s\S]*?)<\/script>/g)];
const { imports } = JSON.parse(scripts.find(([, type]) => type === 'importmap')[2]);
const source = key => Buffer.from(imports[key].split(',')[1], 'base64').toString();
const context = { window: {}, document: { createElement: () => ({}) } };
for (const [, type, js] of scripts) if (!type) runInNewContext(js, context);

test('HTML 无外部资源，模块引用闭合，只有示例入口', () => {
  assert.ok(html.includes("connect-src 'none'"));
  assert.ok(!/<script [^>]*src=|rel="stylesheet"|art\/local|codex-pet|47321/.test(html));
  assert.ok(scripts.at(-1)[2].includes("import 'pigeon/src/main.js'"));
  assert.ok(source('pigeon/src/main.js').includes('const workspace = !fresh;'));
  for (const [key, url] of Object.entries(imports)) {
    assert.ok(url.startsWith('data:text/javascript;base64,'), key);
    assert.doesNotMatch(key, /backend\/(?:live|settings)\.js/);
    const js = source(key);
    assert.ok(!/\b(?:fetch|EventSource|XMLHttpRequest|WebSocket|localStorage|sessionStorage|probeLive|postMessage)\b|art\/local|<a\b[^>]*\bhref=/.test(js), key);
    for (const [, dep] of js.matchAll(/^import .* from '([^']+)'/gm)) assert.ok(imports[dep], `${key} → ${dep}`);
  }
});

test('从打包后的模块读取三语、双指挥分支及全新安装', async t => {
  // 只允许 importmap 中的 data: 模块，不能回退到仓库里的源文件。
  const hook = registerHooks({ resolve(id) {
    assert.ok(Object.hasOwn(imports, id), id);
    return { url: imports[id], shortCircuit: true };
  } });
  t.after(() => hook.deregister());
  globalThis.window = context.window;
  t.after(() => { delete globalThis.window; });
  const { createMock } = await import('pigeon/src/data/mock.js');
  const { createStore } = await import('pigeon/src/store.js');
  const { stageFlow } = await import('pigeon/src/core/stage-flow.js');
  const { channelsOf, mentionsOf } = await import('pigeon/src/core/channels.js');
  const { LANGS, table, setLang } = await import('pigeon/src/i18n.js');
  const { SKINS } = await import('pigeon/src/core/labels.js');
  const { plainFace, preloadPets } = await import('pigeon/src/views/faces.js');
  const { brand } = await import('pigeon/src/icons.js');
  const { g } = await import('pigeon/src/views/parts.js');
  for (const id of ['minimax', 'gemini', 'copilot', 'opencode', 'windsurf', 'cline', 'unknown']) {
    const svg = String(brand(id));
    assert.match(svg, /<svg .*agent-logo.*><(?:path|image) /, id);
    assert.doesNotMatch(svg, /<use|href="(?!data:)|url\(/, id);
    assert.ok(String(g(id, 'bare')).includes(svg), id);
    assert.ok(String(plainFace({ a: id }, 'happy', {})).includes(svg), id);
  }
  preloadPets(assert.fail);
  assert.match(String(plainFace({ a: 'codex' }, 'happy', {})), /lgface.*<svg/);
  for (const a of ['claude', 'dsh']) {
    assert.ok(String(plainFace({ a }, 'working-thinking', {})).includes('src="data:image/svg+xml;'));
  }
  assert.deepEqual(LANGS, ['zh-Hans', 'zh-Hant', 'en']);
  for (const lang of LANGS) {
    setLang(lang);
    const store = createStore(createMock(Date.now(), { workspace: true }));
    store.addAgent({ agent: 'minimax' });
    const st = store.state;
    assert.equal(st.mode, 'demo');
    assert.ok(store.outputUrl('', 'empty-state-1.png').startsWith('data:image/jpeg;'));
    assert.equal(st.ui.view, 'stage');
    assert.deepEqual(st.leads.map(x => x.agent), ['claude', 'codex']);
    const { chain } = stageFlow(st, st.ui.stage.sel);
    assert.equal(chain.rows[0].task.title, table(lang)['sample.flow.brief']);
    assert.deepEqual(chain.rows.filter(x => x.parent === chain.id).map(x => x.status).sort(), ['ok', 'run']);
    const fresh = createStore(createMock(Date.now(), { fresh: true })).state;
    assert.equal(fresh.ui.view, 'conn');
    assert.equal(fresh.S.length + fresh.T.length + fresh.leads.length, 0);
  }
  for (const [name] of SKINS) if (name !== 'plain') {
    const skin = await import(`pigeon/src/skins/${name}.js`);
    assert.equal(typeof skin.default.face, 'function');
    if (name === 'manor') {
      for (const a of ['claude', 'dsh', 'cursor', 'codex']) {
        assert.ok(String(skin.default.face({ a }, 'done', 'happy')).includes('src="data:image/png;'));
      }
    }
  }
  const time = Date.now(), store = createStore(createMock(time, { workspace: true }), {}, { clock: () => time });
  store.openSheet();
  store.sheetSet({ link: 'ssh', step: 2, host: 'user@demo' });
  store.addDevice();
  const ch = channelsOf(store.state)[0];
  const target = mentionsOf(store.state, ch).find(m => m.agent === 'copilot' && store.state.DEV[m.dev].link === 'ssh');
  const { task, result } = store.chanSend({ targets: [target], text: 'Check a draft', chan: ch }).results[0];
  assert.equal(result, 'asking');
  store.qDo(store.state.Q.find(q => q.band === task.id).id, true);
  assert.equal(task.state, 'delivered');
  store.expire(time + 4000);
  assert.equal(task.state, 'lost');
  assert.equal(store.recoverTask(task.id), 'home');
  assert.ok(store.state.FULL[task.id].answer);
});

test('内联美术脚本、动作图、插画和标志可独立使用', () => {
  const { Brand, images, LoftArt, Manor } = context.window.Pigeon;
  assert.ok(Brand.svg('codex') && LoftArt && Manor);
  assert.ok(Brand.pigeon('#123456', 'fly').url.includes('data:image/svg+xml'));
  for (const [path, url] of Object.entries(images)) {
    assert.match(url.slice(0, 50), /^data:image\/(?:svg\+xml|png|jpeg);base64,/, path);
  }
  for (const prefix of ['art/clawd-tank/', 'art/crew/']) {
    assert.equal(Object.keys(images).filter(path => path.startsWith(prefix)).length, 10);
  }
  assert.ok(images['art/manor/hall-night.jpg'] && images['art/manor/hall-day.jpg']);
  assert.ok(!html.includes('<symbol id="minimax"'));
  assert.match(source('pigeon/src/agent-logos.js'), /Copyright \(c\) 2023 LobeHub/);
});

test('离线预览可直接打开配置助手，默认预览仍从指挥台开始', () => {
  const page = buildPreview({ assistant: true });
  const { imports } = JSON.parse(page.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]);
  const main = Buffer.from(imports['pigeon/src/main.js'].split(',')[1], 'base64').toString();
  assert.match(main, /import \{ ASSISTANT \} from 'pigeon\/src\/core\/assistant.js'/);
  assert.match(main, /if \(workspace\) \{ st.ui.view='tasks'; st.ui.chan.id=ASSISTANT; \}/);
  assert.doesNotMatch(source('pigeon/src/main.js'), /st.ui.chan.id=ASSISTANT/);
  assert.ok(!Object.keys(imports).includes('pigeon/src/backend/live.js'));
});
