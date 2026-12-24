// 采集片中用的真实界面：直接从磁盘读 web/，不用开服务器。只在浏览器里换掉示例数据，不改 web/。
import { mkdirSync, readFileSync, existsSync } from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'ui'); mkdirSync(out, { recursive: true });
const X = {
  zh: { chan: '晨屿咖啡新品页', img: '画晨屿咖啡的主图', copy: '写标题和一句卖点', page: '搭新品页，适配手机', dChan: '等成果回来，再验收', rImg: '主图画好了，左侧留白放标题。', rCopy: '定了一版：「把清晨，泡成一座岛。」', rPage: '页面搭好，手机和桌面都看过。', dImg: '正在画晨光和海面', dCopy: '在比较三个标题', dPage: '在写首屏和商品卡', win: '在 Windows 上打开新品页，截图发回来' },
  en: { chan: 'Isle & Dawn launch page', img: 'Draw the hero image', copy: 'Write the headline and tagline', page: 'Build the page, mobile included', dChan: 'Waiting to review', rImg: 'Hero image is done, with room on the left for the headline.', rCopy: 'Picked one: “Morning, brewed into an island.”', rPage: 'Page built. Checked on mobile and desktop.', dImg: 'Painting the morning light', dCopy: 'Comparing three headlines', dPage: 'Building the first screen', win: 'Open the page on Windows and send back a screenshot' } };
const patch = (src, x, step, q) => { const i = src.indexOf('function exportExample(all) {'), j = src.indexOf('\n}\n', i) + 3; return src.slice(0, i) + `function exportExample(all) {
  const x=${JSON.stringify(x)}, step=${step}, dir='/Users/demo/Code/isle-dawn';
  const se=(id,agent,title,done,note)=>{const {model,think}=all.CONN.mac.find(c=>c.a===agent);return {id,cwd:dir,dev:'mac',agent,title,state:done?'done':'run',activity:'',model,think,note}};
  const S=[se('l1','claude',x.chan,false,x.dChan),se('l2','codex',x.img,step>0,step>0?x.rImg:x.dImg),se('l3','antigravity',x.copy,step>0,step>0?x.rCopy:x.dCopy),se('l4','dsh',x.page,step>1,step>1?x.rPage:x.dPage)];
  const mk=(id,time,to,title,done,reply,doing,dur)=>({id,chain:id,time,from:'l1',to,kind:t('common.assign'),title,body:title,dur,...(done?{state:'home',reply}:{state:'flying',doing})});
  const T=[mk('n3','10:40','l4',x.page,step>1,x.rPage,x.dPage,'2:36'),mk('n2','10:39','l3',x.copy,step>0,x.rCopy,x.dCopy,'0:48'),mk('n1','10:38','l2',x.img,step>0,x.rImg,x.dImg,'1:52')];
  let Q=[],DEV={mac:all.DEV.mac},CONN={mac:all.CONN.mac.filter(c=>S.some(s=>s.agent===c.a))};
  if(${q}){DEV=all.DEV;CONN={...all.CONN,mac:CONN.mac};S.push(...all.S.filter(s=>s.dev==='win'));const b=all.T.find(t=>t.id==='t-3a07');T.push({...b,from:'l1',title:x.win,body:x.win,ctx:undefined});Q=[{...all.Q.find(q=>q.id==='q1'),from:{dev:'mac',agent:'claude',session:'l1'},preview:x.win,secrets:[]}];}
  return {...all,DEV,CONN,S,T,Q,NOTES:{},settings:{palette:'classic',theme:'light',lang:'zh-Hans',stageLayout:'top',stageIcon:80}};
}
` + src.slice(j); };
const b = await chromium.launch({ executablePath: process.env.PROMO_BROWSER || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' });
const base = 'http://demo.localhost/', web = path.join(out, '../../../web');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
async function open(l, step, q) {
  const c = await b.newContext({ viewport: { width: 1320, height: 850 }, deviceScaleFactor: 3, locale: l === 'zh' ? 'zh-CN' : 'en-US' }), p = await c.newPage();
  p.on('pageerror', e => console.log(l, step, '页面出错', e.message));
  p.setDefaultTimeout(8000);
  await p.route('**/*', r => { const n = decodeURIComponent(new URL(r.request().url()).pathname).slice(1) || 'index.html', f = path.join(web, n); if (!f.startsWith(web) || n.startsWith('art/local') || !existsSync(f)) return r.fulfill({ status: 404, body: '' });
    return r.fulfill({ contentType: MIME[path.extname(f)] || 'application/octet-stream', body: n.endsWith('data/mock.js') ? patch(readFileSync(f, 'utf8'), X[l], step, q) : readFileSync(f) }); });
  await p.goto(`${base}?workspace=1&example=export&lang=${l === 'zh' ? 'zh-Hans' : 'en'}`); await p.waitForSelector('[data-action=nav]'); await p.waitForTimeout(900); return p;
}
const box = (p, n) => p.evaluate(() => { const r = document.querySelector('#hud').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; }).then(async clip => { console.log(n, JSON.stringify(clip)); await p.evaluate(() => { document.querySelector('.win').style.visibility = 'hidden'; }); await p.screenshot({ path: path.join(out, n + '.png'), clip }); });
await Promise.all(['zh', 'en'].flatMap(l => [
  (async () => { const p = await open(l, 2, false); await p.click('[data-action=nav][data-v=tasks]'); await p.waitForTimeout(500); await p.click('[data-action=chan-view][data-view=timeline]'); await p.waitForTimeout(900); await p.mouse.move(5, 845); await p.screenshot({ path: path.join(out, `channel-${l}.png`) }); await p.click('[data-action=nav][data-v=stage]'); })(),
  ...[0, 1, 2].map(async s => { const p = await open(l, s, false); await p.hover('.hud-top'); await p.waitForTimeout(900); await box(p, `notch-${s}-${l}`); }),
]));
await b.close();
