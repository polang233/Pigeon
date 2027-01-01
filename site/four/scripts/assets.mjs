// 从 reference/ 生成本站自己的素材：像素鸽、图标、转场用的鸽子数据、图片、字体子集。
// 改了 index.html 里的字以后要重跑：npm run assets
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { existsSync } from 'node:fs'
import sharp from 'sharp'
import subsetFont from 'subset-font'
import { LOGOS } from '../../../web/src/agent-logos.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const at = (...p) => path.join(root, ...p)
const out = (f) => at('src/assets', f)
await mkdir(at('src/assets'), { recursive: true })
await mkdir(at('public/licenses'), { recursive: true })

const raw = await readFile(at('reference/sprites.js'), 'utf8')
const SPR = new Function('window', raw + ';return window.SPR')({})
// 脚的粉色在橙底、粉底上看不见，压深一点
const svgOf = (k) => decodeURIComponent(SPR.birds[k].url.split(',').slice(1).join(',')).replaceAll('#e8918f', '#b5453f')
// 悬停的鸽子扇得慢一点
const calm = (s) => seal(s).replaceAll('bob 0.3s', 'bob .42s').replaceAll('flap 0.3s', 'flap .42s')
// 翅膀是转着画的，每格多画一丝，放大后才不露缝
const seal = (s) => {
  const [a, b] = s.split('<g class="wg">')
  return b ? a + '<g class="wg">' + b.replace(/width="(\d+)" height="1"/g, 'width="$1.06" height="1.06"') : s
}
const noLetter = (s) => s.replace(/<rect x="\d+" y="1[3-6]"[^>]*\/>/g, '')
// 送信的都带红信筒，和转场那只一样
const tube = (s) => {
  const px = (x, y, w, c) => `<rect x="${x}" y="${y}" width="${w}" height="1" fill="${c}"/>`
  const art = px(7, 13, 8, '#dc2328') + px(6, 14, 10, '#dc2328') + px(7, 15, 8, '#b0181d') + [13, 14, 15].map((y) => px(8, y, 1, '#fff')).join('')
  return noLetter(s).replace(/(<g class="lt">.*?)<\/g>/s, `$1${art}</g>`)
}
// 标志那只：墨色身体、浅灰翅膀
const logoInk = (s) =>
  s.replaceAll('#727378', '#d2d4d6').replaceAll('#3b3d44', '#2b2c31').replaceAll('#35363b', '#242529').replaceAll('#2d2d30', '#17181b')

for (const k of ['codex', 'antigravity', 'dsh']) {
  await writeFile(out(`${k}-fly.svg`), tube(calm(svgOf(`${k}_fly`))))
  await writeFile(out(`${k}-carry.svg`), noLetter(calm(svgOf(`${k}_fly`))))
  await writeFile(out(`${k}-rest.svg`), svgOf(`${k}_rest`))
}

// 远处的鸟群：README 里写明能接活的其他几家，拿绿鸽子换色，脚下拎各家标志
const mix = (a, b, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')
const dye = (s, c) =>
  s.replaceAll('#12916f', c).replaceAll('#137b5f', mix(c, '#17140f', 0.18)).replaceAll('#155e49', mix(c, '#17140f', 0.42))
    .replaceAll('#89c8b7', mix(c, '#ffffff', 0.5)).replaceAll('#54b097', mix(c, '#ffffff', 0.27))
const logos = await readFile(at('reference/agent-logos.svg'), 'utf8')
const flock = { cursor: '#555963', gemini: '#7c5cd6', copilot: '#c2508f', cline: '#cf8a12', opencode: '#8a6a4a', minimax: '#e0503f' }
for (const [k, c] of Object.entries(flock)) {
  await writeFile(out(`${k}-carry.svg`), noLetter(dye(calm(svgOf('codex_fly')), c)))
  await writeFile(out(`${k}-fly.svg`), tube(dye(calm(svgOf('codex_fly')), c)))
  await writeFile(out(`${k}-rest.svg`), dye(svgOf('codex_rest'), c))
  const mark = k === 'cursor'
    ? SPR.icons.cursor.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
    : logos.match(new RegExp(`<symbol id="${k}"([^>]*)>(.*?)</symbol>`, 's')).slice(1).reduce((attrs, inner) => `<svg xmlns="http://www.w3.org/2000/svg"${attrs}>${inner}</svg>`)
  await writeFile(out(`icon-${k}.svg`), mark.replaceAll('currentColor', mix(c, '#17140f', 0.25)))
}
for (const k of ['claude', 'codex', 'antigravity', 'dsh'])
  await writeFile(out(`icon-${k}.svg`), SPR.icons[k].replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '))

// 下载页的名单用各家实际标志，和应用里同一份
for (const [k, [viewBox, attrs, inner]] of Object.entries(LOGOS))
  if (k !== 'magpie') await writeFile(out(`logo-${k}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${attrs}>${inner}</svg>`.replaceAll('currentColor', '#1c1d21'))
const lobe = (await readFile(at('../../web/src/agent-logos.js'), 'utf8')).match(/\/\* (@lobehub[\s\S]*?SOFTWARE\.)\n/)[1]
await writeFile(at('public/licenses/lobe-icons-MIT.txt'), lobe + '\n')

// 首页的指挥：各家自己的形象，站在 16×18 的格子里；工帽单独一张，换人时会跳
// 工帽和小人的身子来自 clawd-tank（MIT，许可放在 public/licenses）
const box = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 18" shape-rendering="crispEdges">${inner}</svg>`
const px = (list, c) => list.map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`).join('')
const hat = (await readFile(at('reference/clawd-hat.svg'), 'utf8')).match(/<g id="hard-hat">([\s\S]*?)<\/g>/)[1].replace(/<!--.*?-->/g, '').replace(/\s+/g, ' ')
await writeFile(out('hat.svg'), box(`<g transform="translate(.5 0)">${hat}</g>`))
const iconRects = (k) => SPR.icons[k].match(/<rect.*<\/rect>/s)[0]
const markOf = (k) => logos.match(new RegExp(`<symbol id="${k}"[^>]*>(.*?)</symbol>`, 's'))[1]
const limbs = (c) => px([[2, 9, 11, 7], [0, 12, 2, 2], [13, 12, 2, 2]], c)
const eyes = px([[4, 11, 1, 2], [10, 11, 1, 2]], '#1f1410')
const feet = (c) => px([[5, 17, 2, 1], [9, 17, 2, 1]], c)
const vector = (k) => `<g transform="translate(0 1.9) scale(.66)" shape-rendering="auto" fill="${mix(flock[k], '#17140f', 0.1)}" fill-rule="evenodd">${markOf(k).replaceAll('currentColor', mix(flock[k], '#17140f', 0.1))}</g>${feet(mix(flock[k], '#17140f', 0.35))}`
const whale = [[3, 9, 9, 9], [2, 10, 11, 7], [0, 12, 2, 2], [13, 12, 2, 2], [12, 7, 1, 2], [11, 6, 3, 1], [10, 5, 2, 1], [13, 5, 2, 1]]
const bosses = {
  claude: `<g transform="translate(.5 0)">${limbs('#d97757')}${px([[3, 16, 1, 2], [5, 16, 1, 2], [9, 16, 1, 2], [11, 16, 1, 2]], '#d97757')}${eyes}</g>`,
  dsh: `<g transform="translate(.5 0)">${px(whale, '#4d6bfe')}${px([[3, 15, 9, 2], [4, 17, 7, 1]], '#8ea1ff')}${eyes}</g>`,
  codex: `<g transform="translate(0 2)">${iconRects('codex')}</g>${feet('#6b4fd0')}`,
  antigravity: `<g transform="translate(0 4)">${iconRects('antigravity')}</g>`,
  cursor: `<g transform="translate(0 2)" color="#2b2d33">${iconRects('cursor')}</g>`,
  gemini: vector('gemini') + px([[6, 9, 1, 2], [9, 9, 1, 2]], '#fff'),
  copilot: vector('copilot'),
  cline: vector('cline'),
}
for (const [k, v] of Object.entries(bosses)) await writeFile(out(`boss-${k}.svg`), box(v))
// 还会接进来的：灰鸽子拎着省略号
const dots = [3, 9, 15].map((x) => `<rect x="${x}" y="14" width="3" height="3" fill="#33353b"/>`).join('')
await writeFile(out('more-carry.svg'), noLetter(dye(calm(svgOf('codex_fly')), '#7d828b')).replace(/(<g class="lt">.*?)<\/g>/s, `$1${dots}</g>`))
await writeFile(out('claude-carry.svg'), noLetter(calm(svgOf('claude_fly'))))
await writeFile(out('claude-fly.svg'), tube(calm(svgOf('claude_fly'))))
await writeFile(out('claude-rest.svg'), svgOf('claude_rest'))
await writeFile(out('ink-rest.svg'), logoInk(svgOf('ink_rest')))
await copyFile(at('reference/clawd-tank-LICENSE.txt'), at('public/licenses/clawd-tank-MIT.txt'))

// 转场鸽子：按部件拆开，画布里自己扇翅膀
const ink = logoInk(svgOf('ink_fly'))
const [, wing] = ink.split('<g class="wg">')
const legs = ink.split('<g class="lt">')[1].split('</g>')[0]
const body = ink.split('<g class="wg">')[0].split('</g>').slice(1).join('')
const rects = (s) =>
  [...s.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="1" fill="(#\w+)"/g)].map((m) => [+m[1], +m[2], +m[3], m[4]])
await writeFile(
  at('src/bird-data.ts'),
  `// 由 scripts/assets.mjs 生成\nexport type Run = readonly [x: number, y: number, w: number, color: string]\n` +
    `export const BODY: readonly Run[] = ${JSON.stringify(rects(body))}\n` +
    `export const WING: readonly Run[] = ${JSON.stringify(rects(wing))}\n` +
    `export const LEGS: readonly Run[] = ${JSON.stringify(rects(legs).filter((r) => r[1] === 12))}\n`,
)

const logo = await readFile(at('reference/pigeon-logo.svg'), 'utf8')
await writeFile(out('logo.svg'), logo.replace(/<rect id="bg"[^>]*\/>/, '').replace(/<!--[\s\S]*?-->/g, ''))
await copyFile(at('reference/pigeon-logo.svg'), at('public/favicon.svg'))
await copyFile(at('reference/github.svg'), out('github.svg'))
for (const i of [0, 1, 2]) {
  await copyFile(at(`reference/notch-${i}-zh.png`), out(`notch-${i}.png`))
  await copyFile(at(`reference/notch-${i}-en.png`), out(`notch-${i}-en.png`))
}
await sharp(at('reference/hero.jpg')).avif({ quality: 58 }).toFile(out('hero.avif'))
await sharp(at('reference/hero.jpg')).jpeg({ quality: 80, mozjpeg: true }).toFile(out('hero.jpg'))

// 整个字体包有上百兆，只按固定版本取要用的几个文件，缓存在 node_modules/.cache
const cache = at('node_modules/.cache/fonts')
await mkdir(cache, { recursive: true })
const grab = async (pkg, file) => {
  const local = path.join(cache, `${pkg}-${path.basename(file)}`)
  if (!existsSync(local)) {
    execFileSync('curl', ['-fsSL', '--retry', '5', '--retry-all-errors', '-o', local, `https://cdn.jsdelivr.net/npm/@fontsource/${pkg}@6.0.0/${file}`])
  }
  return readFile(local)
}

const html = (await readFile(at('index.html'), 'utf8')) + (await readFile(at('en/index.html'), 'utf8')) + (await readFile(at('src/main.ts'), 'utf8')).replace(/^\s*\/\/.*$/gm, '')
const text = [...new Set(html.replace(/<!--[\s\S]*?-->/g, ''))].join('') + '0123456789，。「」：·'
const fonts = [
  ['fusion-pixel-12px-proportional-sc', 'fusion-pixel-12px-proportional-sc', 400, 'pixel'],
  ['noto-sans-sc', 'noto-sans-sc', 500, 'sans'],
  ['noto-serif-sc', 'noto-serif-sc', 700, 'serif', '把清晨，泡成一座岛。晨屿咖啡Morning, brewed into an island. Isle & Dawn'],
]
for (const [pkg, name, weight, id, only] of fonts) {
  for (const sub of ['latin', id === 'pixel' ? 'extra' : 'chinese-simplified']) {
    const src = await grab(pkg, `files/${name}-${sub}-${weight}-normal.woff2`)
    const chars = [...(only ?? text)].filter((c) => (sub === 'latin') === (c.codePointAt(0) < 0x2000)).join('')
    const buf = await subsetFont(src, chars, { targetFormat: 'woff2' })
    await writeFile(out(`${id}-${sub === 'latin' ? 'latin' : 'sc'}.woff2`), buf)
    console.log(id, sub, (buf.length / 1024).toFixed(1) + ' KB')
  }
  await writeFile(at('public/licenses', `${name}-OFL.txt`), await grab(pkg, 'LICENSE'))
}
