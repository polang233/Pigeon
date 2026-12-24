// 用法：node promo/render.mjs zh|en <输出目录> [--at=1,2.5,…]（只存这些时刻）[--fps=30] [--workers=3]
// 需要 playwright-core（PLAYWRIGHT_CORE 指到它的 index.mjs）和 Microsoft Edge 或 Chrome（PROMO_BROWSER）。
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const dir = path.dirname(fileURLToPath(import.meta.url)), [lang, out] = process.argv.slice(2), opt = Object.fromEntries(process.argv.slice(4).map(a => a.slice(2).split('=')));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const srv = http.createServer((q, r) => { const f = path.join(dir, new URL(q.url, 'http://x').pathname); if (!f.startsWith(dir) || !fs.existsSync(f)) return r.writeHead(404).end(); r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ executablePath: process.env.PROMO_BROWSER || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' });
const open = async () => { const p = await b.newPage({ viewport: { width: 1920, height: 1080 } }); p.on('pageerror', e => { console.error('页面出错', e.message); process.exitCode = 1; }); await p.goto(`http://127.0.0.1:${srv.address().port}/index.html?render=1&lang=${lang}`); await p.waitForFunction('window.ready', null, { timeout: 15000 }); return p; };
const dur = async () => { const p = await open(), d = await p.evaluate(() => window.DUR); await p.close(); return Math.round(d); };
const fps = +(opt.fps || 30), jobs = opt.at ? opt.at.split(',').map(t => [+t, `${lang}-${(+t).toFixed(2).padStart(5, '0')}.jpg`]) : Array.from({ length: (await dur()) * fps }, (_, i) => [i / fps, String(i).padStart(5, '0') + '.jpg']);
const t0 = Date.now(); let n = 0;
await Promise.all(Array.from({ length: Math.min(+(opt.workers || 3), jobs.length) }, async () => { const p = await open(); while (n < jobs.length) { const [t, f] = jobs[n++]; await p.evaluate(t => window.seek(t), t); await p.screenshot({ path: path.join(out, f), type: 'jpeg', quality: opt.at ? 80 : 94 }); } }));
console.log(lang, jobs.length, '帧', ((Date.now() - t0) / 1000).toFixed(1), '秒'); await b.close(); srv.close();
