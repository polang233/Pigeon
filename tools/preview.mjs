// node tools/preview.mjs → .local/workspace-preview/Pigeon预览.html
// 只打包网页演示。以 index.html 和静态 import 为入口，不遍历 art，也不加载应用后端。
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = '.local/workspace-preview/Pigeon预览.html';
const skins = ['manor', 'office', 'loft'];
const languages = ['zh-Hans', 'zh-Hant', 'en'];
const mime = { png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml' };
const allowed = [
  /^(?:index\.html|app\.css|ext\/catalog\.json|i18n\/[\w-]+\.json)$/,
  /^src\/(?:[\w-]+\/)*[\w-]+\.(?:css|js)$/,
  /^assets\/[\w-]+\.(?:svg|png)$/,
  /^art\/(?:[\w-]+\.js|clawd-tank\/LICENSE)$/,
  /^art\/(?:clawd-tank|crew|manor)\/(?:[\w-]+\/)?[\w-]+\.(?:svg|png|jpg)$/,
];

function check(ok, message) {
  if (!ok) throw new Error(message);
}

// 输入限于 web 的公开资源，连中间目录的软链接也不跟随。
function read(file) {
  check(allowed.some(pattern => pattern.test(file)), `不允许打包 web/${file}`);
  let path = root;
  for (const part of ['web', ...file.split('/')]) {
    path = join(path, part);
    check(!lstatSync(path).isSymbolicLink(), `不允许软链接 ${path}`);
  }
  const bytes = readFileSync(path);
  check(bytes.length, `空文件 web/${file}`);
  return bytes;
}
const text = file => read(file).toString('utf8').replaceAll('\r\n', '\n');
const data = (type, bytes) => `data:${type};base64,${bytes.toString('base64')}`;
function svg(file) {
  const source = text(file);
  check(/^<svg\b/m.test(source) && !/<script\b|@import|\bhref\s*=\s*["'](?!#)|url\((?!#)/i.test(source),
    `web/${file} 不是独立 SVG`);
  return source;
}
function image(file) {
  const type = mime[posix.extname(file).slice(1)];
  check(type, `未知图片类型 ${file}`);
  return data(type, type === mime.svg ? Buffer.from(svg(file)) : read(file));
}

// 所有依赖源码形状的改写都要命中恰好一次，改版后报出位置，不静默生成半成品。
// 用回调插入源码，避免 replace 把 $$、$& 等当作替换指令。
function once(file, source, pattern, value) {
  const count = typeof pattern === 'string' ? source.split(pattern).length - 1 : [...source.matchAll(pattern)].length;
  check(count === 1, `web/${file} 预期匹配一次，实际 ${count} 次：${pattern}`);
  return source.replace(pattern, () => value);
}

function checkOffline(file, source) {
  const bad = source.match(/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|probeLive|connectLive|localStorage|sessionStorage|indexedDB|postMessage)\b|art\/local\/|import\.meta|window\.open\(|<a\b[^>]*\bhref=|['"`]\/api\//);
  check(!bad, `web/${file} 仍有外部访问入口：${bad?.[0]}`);
}

function offlineJS(file, images, assistant) {
  let js = text(file);
  const edit = (pattern, value) => { js = once(file, js, pattern, value); };
  switch (file) {
    case 'src/main.js':
      if (assistant) edit('const st = store.state;', "import { ASSISTANT } from './core/assistant.js';\nconst st = store.state;\nif (workspace) { st.ui.view='tasks'; st.ui.chan.id=ASSISTANT; }");
      edit("import { probeLive, connectLive } from './backend/live.js';", '');
      edit(/^const lofts = await probeLive\(\);[\s\S]*?^if \(chrome\) \{[\s\S]*?^}/gm,
        "const live = false;\ndocument.documentElement.dataset.mode = 'demo';");
      edit("const fresh = !live && new URLSearchParams(location.search).get('fresh') === '1';",
        "const fresh = new URLSearchParams(location.search).get('fresh') === '1';");
      edit("const workspace = !live && !fresh && new URLSearchParams(location.search).get('workspace') === '1';",
        'const workspace = !fresh;');
      edit(/^if \(live\) \{\n  const hub = await connectLive\([^\n]+\n  data = hub\.data; backend = hub\.backend;\n} else \{/gm, '{');
      // workspace 的初始界面固定为简体，创建任务时也要用同一种语言。
      edit("setLang(pickLang(load(KEY.settings)?.lang, navigator.languages));",
        "setLang(workspace ? 'zh-Hans' : pickLang('system', navigator.languages));");
      edit(/^const sysLangs = live \? await fetch\('\/api\/lang'\).*;$/gm, 'const sysLangs = navigator.languages;');
      break;
    case 'src/i18n.js': {
      const tables = Object.fromEntries(languages.map(l => {
        const table = JSON.parse(text(`i18n/${l}.json`));
        check(table?.['demo.title'] && table['sample.flow.brief'], `${l} 缺少示例词条`);
        return [l, table];
      }));
      edit(/^const tables = \{\};\nlet cur = SOURCE;[\s\S]*?^await Promise\.all\(LANGS\.map\(.*;$/gm,
        `const tables = ${JSON.stringify(tables)};\nlet cur = SOURCE;`);
      break;
    }
    case 'src/data/magpie.js':
      // 保留原来的示例额度、开关、手动刷新和换语言逻辑。
      edit(/^async function getMagpie\(route, signal\) \{[\s\S]*?^}/gm, '');
      edit(/^  async function read\(manual = false\) \{[\s\S]*?^  }$/gm, '  function read() { if (allowed()) demo(true); }');
      edit(/^    if \(st\.mode === 'live'\) \{\n      const r = await fetch\('\/api\/antigravity\/usage'[\s\S]*?^    } else data = demoUsage\(Date\.now\(\)\);/gm,
        '    data = demoUsage(Date.now());');
      break;
    case 'src/views/datapanel.js':
      edit("import { api } from '../backend/live.js';", '');
      edit(/^  try \{ S\.inv = await api\('\/api\/data'\);[\s\S]*?^  redraw\(\);$/gm, '');
      edit(/^      S\.busy = true; redraw\(\);[\s\S]*?^      S\.busy = false; S\.ask = false; redraw\(\);$/gm, '');
      break;
    case 'src/views/settings.js':
      edit('location.assign(u.href);', "if (u.protocol === 'file:') location.assign(u.href);");
      break;
    case 'src/views/agents.js':
      // 独立文件没有原生登录桥，沿用网页的登录说明。
      if (js.includes('pigeonClaudeLogin')) {
        edit(/^const loginBridge = .*pigeonClaudeLogin;\nasync function loginClaude\(\) \{[\s\S]*?^}/gm, '');
        edit(/^  if \(cli.login === 'loggedOut' && loginBridge\(\)\?\.postMessage\) \{[\s\S]*?^  }$/gm, '');
        edit("'ag-claude-login': loginClaude,", '');
      }
      break;
    case 'src/views/faces.js':
      // 不尝试加载私有宠物，直接走像素标志的动画。
      edit(/^const PET = \{ codex: .*;$/gm, '');
      edit(/^export function preloadPets\(onBad\) \{[\s\S]*?^}/gm, 'export function preloadPets() {}');
      edit(/^  if \(PET\[n\.a\] && !petBad\[n\.a\]\) \{[\s\S]*?^  }$/gm, '');
      edit("n.a === 'dsh' ? `art/crew/dsh-${pose}.svg?v=${CREW_V}` : `art/clawd-tank/clawd-${pose}.svg?v=${CLAWD_V}`",
        "window.Pigeon.images[n.a === 'dsh' ? `art/crew/dsh-${pose}.svg` : `art/clawd-tank/clawd-${pose}.svg`]");
      break;
    case 'src/views/extensions.js':
      // 目录直接内嵌。图片都在外面，离线文件里只看文字和布局
      edit(/^    const res = await fetch\('ext\/catalog\.json'\).*;$/gm, `    const v = readCatalog(${JSON.stringify(JSON.parse(text('ext/catalog.json')))});`);
      edit("live() ? `/api/extensions/file/${f.file.split('/').pop()}` : f.file", 'f.file');
      break;
    case 'src/skins/manor.js':
      for (const time of ['day', 'night']) {
        const path = `art/manor/hall-${time}.jpg`;
        images[path] ??= image(path);
        edit(`'${path}'`, `window.Pigeon.images['${path}']`);
      }
      edit('src="art/manor/${n.a}/${p}.png"', 'src="${window.Pigeon.images[`art/manor/${n.a}/${p}.png`]}"');
      break;
    case 'src/backend/demo.js':
      edit("DEMO_IMG[baseOf(p)] || ''", "window.Pigeon.images[DEMO_IMG[baseOf(p)]] || ''");
      for (const [, path] of js.matchAll(/: '((?:art|assets)\/[^']+)'/g)) images[path] ??= image(path);
      break;
  }
  // 不读写浏览器以前的偏好。外链只保留原来的文字，右键和中键也不会打开外站。
  js = js.replaceAll('localStorage.getItem(', 'window.Pigeon.memory.get(')
    .replaceAll('localStorage.setItem(', 'window.Pigeon.memory.set(')
    .replace(/(<a\b[^>]*?) href="[^"]+" target="_blank" rel="[^"]+"/g, '$1 aria-disabled="true"')
    .replace(/^[ \t]*\/\/.*$/gm, '');
  checkOffline(file, js);
  return js;
}

function bundle(assistant) {
  const images = {};
  const poses = ['happy', 'idle-living', 'notification', 'sleeping', 'working-building', 'working-conducting',
    'working-confused', 'working-juggling', 'working-thinking', 'working-typing'];
  for (const pose of poses) {
    for (const file of [`art/clawd-tank/clawd-${pose}.svg`, `art/crew/dsh-${pose}.svg`]) images[file] = image(file);
  }
  for (const agent of ['claude', 'dsh', 'cursor', 'codex']) {
    for (const pose of ['conduct', 'done', 'error', 'idle', 'sleep', 'think', 'wait', 'work']) {
      const file = `art/manor/${agent}/${pose}.png`;
      images[file] = image(file);
    }
  }

  // data: 模块没有可用的相对路径。每个模块只收一次，保留循环引用和按需加载。
  const imports = {};
  function add(file) {
    check(file.startsWith('src/') && file.endsWith('.js') && !/^src\/backend\/(live|settings)\.js$/.test(file),
      `不支持的模块 ${file}`);
    const key = 'pigeon/' + file;
    if (key in imports) return key;
    imports[key] = null;
    let js = offlineJS(file, images, assistant);
    const statement = /^import (\{[\w$,\s]+\}|[\w* ]+) from '(\.\.?\/[\w./-]+\.js)';$/gm;
    const dynamic = 'import(`../skins/${name}.js`)';
    let rest = js.replace(statement, '');
    if (file === 'src/views/stage.js') {
      for (const name of skins) add(`src/skins/${name}.js`);
      rest = rest.replace(dynamic, '');
      js = once(file, js, dynamic, 'import(`pigeon/src/skins/${name}.js`)');
    }
    check(!/\bimport\b|^export [*{].* from /m.test(rest), `web/${file} 有未处理的模块引用`);
    js = js.replace(statement, (_, names, dep) => `import ${names} from '${add(posix.join(posix.dirname(file), dep))}';`);
    imports[key] = data('text/javascript', Buffer.from(js));
    return key;
  }
  const entry = add('src/main.js');
  return `<script>window.Pigeon.memory = new Map(); window.Pigeon.images = ${JSON.stringify(images)};</script>
<script type="importmap">${JSON.stringify({ imports })}</script>
<script type="module">import '${entry}';</script>`;
}

function style(file) {
  const css = text(file).replace(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/g, (_, path) =>
    `url("${image(posix.join(posix.dirname(file), path))}")`);
  check(!/@import|<\/style|url\((?!"data:image\/)/i.test(css), `web/${file} 有未处理的样式引用`);
  return `<style>\n${css}\n</style>`;
}

export function buildPreview({ assistant = false } = {}) {
  const index = 'index.html';
  let html = text(index);
  const edit = (pattern, value) => { html = once(index, html, pattern, value); };
  edit('<meta charset="utf-8">', `<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">`);
  edit('href="assets/favicon.png"', `href="${image('assets/favicon.png')}"`);
  edit('<link rel="stylesheet" href="app.css">', style('app.css'));
  html = html.replace(/<link rel="stylesheet" href="(src\/[\w-]+\.css)">/g, (_, file) => style(file));
  edit('<body>', `<body>\n<!-- clawd-tank\n${text('art/clawd-tank/LICENSE')}-->`);
  for (const name of ['loft-art', 'brand', 'manor']) {
    const file = `art/${name}.js`, js = text(file);
    checkOffline(file, js);
    check(!/<\/script/i.test(js), `web/${file} 不能直接内联`);
    new Script(js, { filename: file });
    edit(`<script src="${file}"></script>`, `<script>\n${js}\n</script>`);
  }
  edit('<script type="module" src="src/main.js"></script>', bundle(assistant));
  check(!/<link(?! rel="icon" href="data:)|<script[^>]*\bsrc=|<(?:img|iframe|source|base)\b|<a\b[^>]*\bhref=/i.test(html),
    'web/index.html 有未处理的资源引用');
  return html;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const html = buildPreview();
  let scratch = root;
  for (const part of ['.local', 'workspace-preview', 'offline']) {
    scratch = join(scratch, part);
    const stat = lstatSync(scratch, { throwIfNoEntry: false });
    if (stat) check(stat.isDirectory(), `不能写入 ${scratch}，需要普通目录`);
    else mkdirSync(scratch);
  }
  const temp = join(scratch, `preview-${process.pid}.tmp`);
  writeFileSync(temp, html, { flag: 'wx' });
  renameSync(temp, join(root, output));
  console.log(`已生成 ${output}（${Buffer.byteLength(html)} 字节）`);
}
