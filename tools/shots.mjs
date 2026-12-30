// 给 README 截演示页的图：用无界面的 Microsoft Edge 打开演示（python3 tools/serve.py），按步骤点几下，存成 PNG。
// 用法（在仓库根目录）：node tools/shots.mjs [演示地址，默认 http://localhost:5189/] [输出目录，默认 docs/images] [只截哪几张，逗号分隔] [--lang=zh-Hans|zh-Hant|en]
// --lang 让演示页以为系统是这种语言（默认简体）；不是简体时文件名后面加上语言，比如 stage.en.png。
import { spawn, execFileSync } from 'node:child_process';
import { accessSync, constants, writeFileSync, mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const flags = process.argv.slice(2).filter(a => a.startsWith('--')), args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const lang = flags.find(a => a.startsWith('--lang='))?.slice(7) || 'zh-Hans';
if (!['zh-Hans', 'zh-Hant', 'en'].includes(lang)) { console.error('--lang 只能是 zh-Hans、zh-Hant、en'); process.exit(64); }
const suffix = lang === 'zh-Hans' ? '' : '.' + lang;
const address = new URL(args[0] || 'http://127.0.0.1:5189/');
if (address.protocol !== 'http:' || !['localhost','127.0.0.1'].includes(address.hostname) || address.port==='47321') {
  throw Error('请使用 tools/serve.py 的本机演示端口');
}
address.searchParams.set('workspace','1');
address.searchParams.set('lang',lang);
const out = args[1] || 'docs/images';
mkdirSync(out, { recursive: true });
const W = 1320, H = 850;
const browser = process.env.PIGEON_SHOTS_BROWSER || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
accessSync(browser, constants.X_OK);
const prof = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'pigeon-shots-'));
const child = spawn(browser, [
  '--headless', '--remote-debugging-port=0', '--disable-background-networking', '--disable-sync', '--no-default-browser-check', `--user-data-dir=${prof}`, '--no-first-run',
  '--hide-scrollbars', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

let failed = false;
try {
let targets;
for (let i = 0; i < 80; i++) { try {
  const PORT = Number(readFileSync(join(prof,'DevToolsActivePort'),'utf8').split('\n')[0]);
  if (!PORT) throw Error('未启动');
  targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); break; } catch { await sleep(200); } }
const page = targets?.find(t => t.type === 'page' && t.url === 'about:blank');
if(!page) throw Error('无法启动临时截图进程');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve,reject) => {
  const timer=setTimeout(()=>reject(Error('无法连接临时截图进程')),12000);
  ws.addEventListener('open',()=>{clearTimeout(timer);resolve()}, {once:true});
  ws.addEventListener('error',()=>{clearTimeout(timer);reject(Error('连接临时截图进程出错'))},{once:true});
});
let id = 0; const wait = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((resolve,reject) => {
  const i=++id;
  const timer=setTimeout(()=>{wait.delete(i);reject(Error('未收到截图进程响应 '+method))},12000);
  wait.set(i,r=>{clearTimeout(timer); if(r.error)reject(Error(method+': '+r.error.message));else resolve(r)});
  ws.send(JSON.stringify({id:i,method,params}));
});
const js = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(expr + ': ' + JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result?.result?.value; };
const click = sel => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('没找到 ' + ${JSON.stringify(sel)}); e.click(); })()`);

await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
// 演示页的设置是“跟随系统”，看的是 navigator.languages；日期、数字的格式看 Intl 的默认语言
await cdp('Network.setUserAgentOverride', { userAgent: (await cdp('Browser.getVersion')).result.userAgent, acceptLanguage: lang });
await cdp('Emulation.setLocaleOverride', { locale: lang });
// 紧凑的交接示例与完整工作区各有独立的本地偏好。截图之间不继承上一个画面的设置。
const fresh = async name => {
  await cdp('Storage.clearDataForOrigin', { origin: address.origin, storageTypes: 'local_storage' });
  // 交回详情展开时保留上方的并行分支和下方仍在执行的任务。
  await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: { channels: 992, usage: 1080 }[name] || H, deviceScaleFactor: 2, mobile: false });
  const url = new URL(address);
  if (['channels', 'details', 'notch-overview', 'notch-bars', 'notch-aurora', 'notch-pixel', 'notch-off'].includes(name)) url.searchParams.set('example', 'export');
  await cdp('Page.navigate', { url: url.href }); await sleep(800);
  // 浏览器刚起来时第一页常常还没画出侧栏就截了，等到侧栏的导航出来再多等一会儿
  for (let i = 0; i < 50 && !(await js("!!document.querySelector('[data-action=nav]')")); i++) await sleep(200);
  if (!await js("!!document.querySelector('[data-action=nav]')")) throw Error('演示页未就绪');
  await sleep(1000);
};
const shot = async (name, clip) => {
  // 刘海的图只要面板：把后面的窗口藏起来，圆角外面不漏出指挥台上的字
  if (clip === 'hud') { await js("document.querySelector('.win').style.visibility = 'hidden'"); await sleep(150); clip = await hudBox(); }
  const r = await cdp('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
  const f = join(out, name + suffix + '.png'); writeFileSync(f, Buffer.from(r.result.data, 'base64'));
  if (!clip) execFileSync('sips', ['-Z', '1600', f], { stdio: 'ignore' }); // 整页截图缩到 1600 宽，省点体积
  console.log('存了', name);
};

// 刘海的几张只截面板本身（连着下沿的横条），不带后面的指挥台；高度按展开后实际多高，英文常比中文高
const hudBox = async () => JSON.parse(await js(`(() => { const h = document.querySelector('#hud'), r = h.getBoundingClientRect();
  const bottom = Math.max(r.bottom, ...[...h.querySelectorAll('*')].map(e => e.getBoundingClientRect()).filter(b => b.width && b.height).map(b => b.bottom));
  return JSON.stringify({ x: Math.floor(r.left) - 14, y: 0, width: Math.ceil(r.width) + 28, height: Math.ceil(bottom) + 10 }); })()`));
// 快速派活：设置 → 外观 → 刘海里的“试一下”，再回到指挥台（鼠标移上去展开的总览，点侧栏时会收起，所以总览直接发一个鼠标移入）
const notchDemo = async state => { await click('#settings'); await sleep(700); await click('[data-action=set-cat][data-cat=look]'); await sleep(200); await click('[data-action=set-tab][data-tab=notch]'); await sleep(400); await click(`[data-action=hud-demo][data-state=${state}]`); await sleep(300); await click('[data-action=nav][data-v=stage]'); await sleep(1200); };
const steps = [
  ['stage', async () => {
    await click('.stage-options summary');
    await js(`(() => {
      const size = document.querySelector('[data-action=grid-setting][data-k=stageIcon]');
      size.value = '72';
      size.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await click('.stage-options summary'); await sleep(800);
  }],
  ['layout', async () => { await click('.stage-options summary'); await sleep(400); }],
  ['channels', async () => {
    await click('[data-action=nav][data-v=tasks]');
    await sleep(300);
    await click('[data-action=chan-view][data-view=timeline]');
    await sleep(500);
    await click('.tl-back[data-id=csv]'); await sleep(250);
    await click('[data-action=msg-section][data-k="csv:files"]');
    await js(`(() => {
      const select = document.querySelector('#co-agent-0');
      // 值里带着工作目录，取“新开对话”里的那个 Codex
      select.value = [...select.options].map(o => o.value).find(v => v.startsWith('["codex@mac","",')) || '';
      if (!select.value) throw Error('找不到 Codex');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(750);
  }],
  ['details', async () => {
    await click('[data-action=nav][data-v=tasks]'); await sleep(450);
    await click('[data-action=chan-view][data-view=timeline]'); await sleep(450);
    await click('.tl-card[data-id=csv]'); await sleep(650);
  }],
  ['usage', async () => {
    await click('[data-action=nav][data-v=conn]'); await sleep(600);
    await click('[data-action=refresh-agy-quota]'); await sleep(300);
    await js("document.querySelector('.usage').scrollIntoView({block:'start'})");
    await sleep(3500);
  }],
  ['rules', async () => { await click('[data-action=nav][data-v=route]'); await sleep(1500); }],
  ['connect', async () => { await click('[data-action=nav][data-v=conn]'); await sleep(1500); }],
  // 扩展页的图从各项目的网站取，等它们都到了再截；取不到的会显示名字开头，截完看一眼
  ...[['ext-themes', 'claude', 'theme'], ['ext-pets', 'codex', 'pet'], ['ext-plugins', 'dsh', 'plugin']].map(([name, agent, kind]) => [name, async () => {
    await click('[data-action=nav][data-v=ext]'); await sleep(400);
    await click(`[data-action=ext-agent][data-v=${agent}]`); await sleep(200);
    await click(`[data-action=ext-kind][data-v=${kind}]`); await sleep(300);
    if (kind === 'theme') { await click('[data-action=ext-moment][data-v=day]'); await sleep(200); }
    for (let i = 0; i < 100 && !(await js("[...document.querySelectorAll('.main img, main img')].filter(e => e.getBoundingClientRect().top < innerHeight).every(e => e.complete)")); i++) await sleep(200);
    await sleep(800);
  }]),
  ['changes', async () => {
    await click('[data-action=nav][data-v=conn]'); await sleep(700);
    await js("document.querySelector('[data-action=chg-toggle][aria-expanded=false]')?.click()");
    await sleep(450); await click('[data-action=chg-open]'); await sleep(800);
    await js("document.querySelector('#sec-chg').scrollIntoView({ block: 'start' })");
    await sleep(600);
  }],
  ['relay', async () => { await click('[data-action=nav][data-v=conn]'); await sleep(800); await click('[data-action=dev-card-toggle][data-dev=win]'); await sleep(500); await click('[data-action=dev-panel][data-dev=win]'); await sleep(500); await js("document.querySelector('.devpanel').closest('.dcard').scrollIntoView({ block: 'start' })"); await sleep(600); }],
  ...['bars', 'aurora', 'pixel', 'off'].map(light => ['notch-' + light, async () => {
    await click('#settings'); await sleep(500);
    await click('[data-action=set-cat][data-cat=look]'); await sleep(250);
    await click('[data-action=set-tab][data-tab=notch]'); await sleep(300);
    await click(`[data-action=set][data-k=light][data-v=${light}]`);
    await sleep(300);
    await click('[data-action=nav][data-v=stage]'); await sleep(650);
  }, 'hud']),
  ['notch-overview', async () => { await js("document.querySelector('.hud-top').dispatchEvent(new MouseEvent('mouseenter'))"); await sleep(1200); }, 'hud'],
  // “拆活前问你”还没做，先把示例里的那件拦掉再截
  ['notch-approve', async () => {
    await click('#ear-r .need'); await sleep(800);
    await js("document.querySelector('#hud .qk.split').closest('button').click()"); await sleep(400);
    await js("document.querySelector('#hud .qi.on [data-action=qno]').click()"); await sleep(5000);
    if (!await js("!!document.querySelector('#hud .qi')")) { await click('#ear-r .need'); await sleep(800); }
    await js("document.querySelector('#hud .qi:not(.on) .qk.relay')?.closest('button').click()"); await sleep(800);
  }, 'hud'],
  ['notch-compose', async () => { await notchDemo('compose'); }, 'hud'],
];
const only = args[2]?.split(',');
for (const [name, run, clip] of steps) {
  if (only && !only.includes(name)) continue;
  await fresh(name);
  try { await run(); await shot(name, clip); } catch (e) { failed=true; console.log('失败', name, e.message); }
}
ws.close();
} finally {
  if (child.exitCode === null && !child.signalCode) {
    const closed = new Promise(resolve=>child.once('close',resolve));
    child.kill(); await closed;
  }
  rmSync(prof,{recursive:true,force:true,maxRetries:3});
}
if(failed) process.exitCode=1;
