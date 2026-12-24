import { writeFile } from 'node:fs/promises';

// 用法：node promo/social/render.mjs，出中英两张 1280×640。
// 需要 playwright-core（PLAYWRIGHT_CORE 指到它的 index.mjs）和 Microsoft Edge 或 Chrome（PROMO_BROWSER）。
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const width = 1280;
const height = 640;
const browser = await chromium.launch({
  executablePath: process.env.PROMO_BROWSER || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  headless: true,
  args: ['--allow-file-access-from-files', '--disable-background-networking'],
});

try {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    offline: true,
  });
  const page = await context.newPage();

  for (const lang of ['zh', 'en']) {
    const banner = new URL('banner.html', import.meta.url);
    banner.searchParams.set('lang', lang);
    await page.goto(banner.href);
    await page.evaluate(() => {
      if (!window.bannerReady) throw new Error('横幅素材未加载');
      return window.bannerReady;
    });

    const png = await page.screenshot({ type: 'png' });
    if (png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height || png[25] !== 2) {
      throw new Error(`${lang} 横幅须为 ${width}×${height} 的 RGB PNG`);
    }
    if (png.length >= 1_000_000) throw new Error(`${lang} 横幅须小于 1 MB`);

    const output = new URL(`pigeon-social-${lang}.png`, import.meta.url);
    await writeFile(output, png);
    console.log(`pigeon-social-${lang}.png · ${png.length} B`);
  }
} finally {
  await browser.close();
}
